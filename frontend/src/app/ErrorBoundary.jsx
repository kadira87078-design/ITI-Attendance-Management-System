import { Component } from 'react';
import { Link } from 'react-router-dom';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    // eslint-disable-next-line no-console
    console.error('Route error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="not-allowed card">
          <h1>Something went wrong</h1>
          <p>An unexpected error occurred while loading this page.</p>
          <Link className="btn btn-primary" to="/dashboard" style={{ marginTop: 12, display: 'inline-flex' }}>
            Back to Dashboard
          </Link>
        </div>
      );
    }
    return this.props.children;
  }
}
